/**
 * The words of Settings ▸ Personal ▸ Secrets. Four words carry Personal pages:
 * Personal, secret, variable and host; nothing here names the mechanism a value
 * travels by.
 */

import {
  formatSettingsDate,
  onSettingsDate,
} from "@/lib/settings/settings-date";
import { validateSingleSecretDomainPattern } from "@/lib/sandboxes/secret-domain-patterns";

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
export const SECRETS_INLINE_EMPTY_TEXT = "No secrets yet.";
export const SECRET_SAVED_UNBOUND_NOTICE =
  "Saved. Set up access to use this secret.";
export const SECRET_SCOPED_ACCESS_UNSUPPORTED_LINE =
  "Access changes aren't available in this environment right now.";
export const SECRET_FIXED_ACCESS_READONLY_LINE =
  "Shared access for this secret is fixed and read-only here.";

export type SecretScopedStatusWord =
  | "saved_only"
  | "applying"
  | "active"
  | "removing"
  | "failed";

export function secretSavedWithExistingRuleNotice(input: {
  readonly name: string;
  readonly configurationName: string;
  readonly sandboxLabel: string;
  readonly status: SecretScopedStatusWord;
}): string {
  if (input.status === "applying") {
    return `${input.name} saved. Applying access in ${input.sandboxLabel}.`;
  }
  return `${input.name} saved. An existing rule in ${input.configurationName} gives ${input.sandboxLabel} access.`;
}

export function secretSavedEnvironmentNotice(input: {
  readonly name: string;
  readonly configurationName: string;
  readonly status: SecretScopedStatusWord;
  readonly patterns: readonly string[];
}): string {
  if (input.status === "applying") {
    return `${input.name} saved. Applying across ${input.configurationName}.`;
  }
  if (input.status === "failed") {
    return `${input.name} saved. Access didn't finish applying.`;
  }
  if (input.patterns.length > 0) {
    return `${input.name} saved. Limited to ${input.patterns.join(", ")}.`;
  }
  return `${input.name} saved. Available to every sandbox in ${input.configurationName}.`;
}

export function secretAccessOutcomeNotice(input: {
  readonly name: string;
  readonly sandboxLabel: string | null;
  readonly status: SecretScopedStatusWord;
}): string {
  switch (input.status) {
    case "active":
      return input.sandboxLabel !== null
        ? `${input.name} is ready in ${input.sandboxLabel}.`
        : `${input.name} access updated.`;
    case "applying":
      return input.sandboxLabel !== null
        ? `Applying ${input.name} access in ${input.sandboxLabel}.`
        : `Applying access for ${input.name}.`;
    case "removing":
      return `Removing sandbox access for ${input.name}.`;
    case "saved_only":
      return `${input.name} saved privately.`;
    case "failed":
      return `Couldn't finish applying access for ${input.name}. Check access and try again.`;
  }
}

export function secretReplacedNotice(name: string): string {
  return `${name} updated. Access is unchanged.`;
}

export function secretRemovedNotice(name: string): string {
  return `${name} removed. Access revoked.`;
}

/** A create whose answer never arrived may still have been saved. */
export function secretCreateUnconfirmedMessage(name: string): string {
  return `Couldn't confirm ${name} was saved. Try again.`;
}

/** A replacement whose answer never arrived may still have been saved. */
export const SECRET_REPLACE_UNCONFIRMED =
  "Couldn't confirm the new value was saved. Try again.";

export function secretReplaceImpactLine(input: {
  readonly accessMode: SecretInlineAccessMode | null;
  readonly configurationName: string;
  readonly sandboxLabel: string | null;
  readonly hasFixedDestinations: boolean;
}): string {
  if (input.accessMode === "environment") {
    return `This change affects every sandbox in ${input.configurationName}.`;
  }
  if (input.sandboxLabel !== null) {
    return `This change affects ${input.sandboxLabel}.`;
  }
  if (input.hasFixedDestinations) {
    return "This change affects sandboxes with access to this secret.";
  }
  return "The old value will stop working.";
}

export function joinSandboxLabels(labels: readonly string[]): string | null {
  if (labels.length === 0) return null;
  if (labels.length === 1) return labels[0] ?? null;
  if (labels.length === 2) {
    const first = labels[0] ?? "";
    const second = labels[1] ?? "";
    return `${first} and ${second}`;
  }
  const first = labels[0] ?? "";
  const second = labels[1] ?? "";
  return `${first}, ${second} and ${labels.length - 2} more`;
}

type SecretInlineAccessMode = "fixed" | "deferred" | "scoped" | "environment";

function secretInlineEnvironmentUsageLine(
  status: SecretScopedStatusWord | null,
): string {
  if (status === "applying") {
    return "Applying environment access.";
  }
  if (status === "failed") {
    return "Access update didn't finish. Open Domain limits to retry.";
  }
  return "Available to every sandbox in this environment.";
}

function secretInlineFixedUsageLine(input: {
  readonly joined: string | null;
  readonly fixedDestinations: readonly string[];
}): string {
  if (input.joined !== null) {
    return `Available to ${input.joined}.`;
  }
  if (input.fixedDestinations.length > 0) {
    return `Available for ${input.fixedDestinations.join(", ")}.`;
  }
  return "Available to configured sandboxes.";
}

function secretInlineScopedUsageLine(input: {
  readonly status: SecretScopedStatusWord | null;
  readonly joined: string | null;
  readonly sandboxLabel: string | null;
  readonly patterns: readonly string[];
}): string {
  if (input.status === null) {
    return input.joined !== null
      ? `Checking access for ${input.joined}.`
      : "Checking sandbox access.";
  }
  switch (input.status) {
    case "applying":
      return input.sandboxLabel !== null
        ? `Applying access to ${input.sandboxLabel}.`
        : "Applying sandbox access.";
    case "removing":
      return "Removing sandbox access.";
    case "failed":
      return "Access update didn't finish. Open Manage access to retry.";
    case "active":
      if (input.sandboxLabel !== null && input.patterns.length > 0) {
        return `Available to ${input.sandboxLabel} (${input.patterns.join(", ")}).`;
      }
      return input.sandboxLabel !== null
        ? `Available to ${input.sandboxLabel}.`
        : "No sandbox access yet.";
    case "saved_only":
      return "No sandbox access yet.";
  }
}

export function secretInlineRemoveImpact(input: {
  readonly accessMode: SecretInlineAccessMode;
  readonly holderLabels: readonly string[];
  readonly fixedDestinations: readonly string[];
}): { readonly summary: string; readonly detailLabels: readonly string[] } {
  if (input.accessMode === "environment") {
    return {
      summary: "Every sandbox in this environment will lose access.",
      detailLabels: input.holderLabels,
    };
  }
  if (input.holderLabels.length === 1) {
    const label = input.holderLabels[0] ?? "";
    return {
      summary: `${label} will lose access.`,
      detailLabels: input.holderLabels,
    };
  }
  if (input.holderLabels.length > 1) {
    return {
      summary: `${input.holderLabels.length} sandboxes will lose access.`,
      detailLabels: input.holderLabels,
    };
  }
  if (input.accessMode === "fixed" && input.fixedDestinations.length > 0) {
    return {
      summary: `Sandboxes using ${input.fixedDestinations.join(", ")} will lose access.`,
      detailLabels: [],
    };
  }
  return { summary: "No sandbox uses this secret.", detailLabels: [] };
}

export function secretInlineRemoveImpactLine(input: {
  readonly accessMode: SecretInlineAccessMode;
  readonly sandboxLabel: string | null;
  readonly holderLabels?: readonly string[];
  readonly fixedDestinations: readonly string[];
}): string {
  const holderLabels =
    input.holderLabels ??
    (input.sandboxLabel !== null ? [input.sandboxLabel] : []);
  return secretInlineRemoveImpact({
    accessMode: input.accessMode,
    holderLabels,
    fixedDestinations: input.fixedDestinations,
  }).summary;
}

export function secretInlineUsageLine(input: {
  readonly accessMode: SecretInlineAccessMode;
  readonly status: SecretScopedStatusWord | null;
  readonly sandboxLabel: string | null;
  readonly sandboxLabels?: readonly string[];
  readonly patterns: readonly string[];
  readonly fixedDestinations: readonly string[];
}): string {
  const labels =
    input.sandboxLabels ??
    (input.sandboxLabel !== null ? [input.sandboxLabel] : []);
  const joined = joinSandboxLabels(labels);
  if (input.accessMode === "environment") {
    return secretInlineEnvironmentUsageLine(input.status);
  }
  if (input.accessMode === "fixed") {
    return secretInlineFixedUsageLine({
      joined,
      fixedDestinations: input.fixedDestinations,
    });
  }
  return secretInlineScopedUsageLine({
    status: input.status,
    joined,
    sandboxLabel: input.sandboxLabel,
    patterns: input.patterns,
  });
}

export function secretEnvironmentAudienceLine(
  configurationName: string,
): string {
  return `Every sandbox in ${configurationName} can use this secret.`;
}

function secretEnvironmentDomainLimitPhrase(pattern: string): string {
  const verdict = validateSingleSecretDomainPattern(pattern);
  if (verdict.kind === "valid") {
    if (verdict.parsed.includeSubdomains) {
      return `${verdict.parsed.baseDomain} and its subdomains`;
    }
    return verdict.parsed.baseDomain;
  }
  return pattern;
}

export function secretEnvironmentDomainSummary(
  patterns: readonly string[],
): string {
  if (patterns.length === 0) {
    return "No domain limit on this key.";
  }
  return patterns.map(secretEnvironmentDomainLimitPhrase).join(", ");
}

export function secretEnvironmentWidenDisclosureLine(
  configurationName: string,
): string {
  return `Removing the last limit applies this secret across ${configurationName}, within the environment network policy.`;
}

export function formatSecretUpdatedDate(updatedAtMs: number): string {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return "Recently";
  if (Math.abs(Date.now() - updatedAtMs) < 60_000) return "Just now";
  return formatSettingsDate(updatedAtMs, false);
}
