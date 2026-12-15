import { validateSingleSecretDomainPattern } from "@/lib/sandboxes/secret-domain-patterns";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-secret-scoped-access";

export function destinationHostPattern(
  destinationLabel: string | null,
): string | null {
  if (destinationLabel === null || destinationLabel.trim().length === 0) {
    return null;
  }
  const host = destinationLabel.trim().toLowerCase();
  const verdict = validateSingleSecretDomainPattern(host);
  if (verdict.kind !== "valid") return null;
  return verdict.parsed.canonical;
}

export interface SecretDomainReachInput {
  readonly patterns: readonly string[];
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly capabilitiesLoaded?: boolean;
}

/**
 * What the environment's network policy adds to a key's own domain limit.
 * `warn` reaches every destination (an unlisted one is only recorded), so a
 * non-empty warn list is not exhaustive; `enforce` refuses every domain off
 * its list, so an empty enforced list leaves no domain reachable.
 */
type PolicyReach =
  | "unknown"
  | "unavailable"
  | "warn-empty"
  | "warn-listed"
  | "enforce-empty"
  | "enforce-listed";

function policyReachOf(input: SecretDomainReachInput): PolicyReach {
  if (input.capabilitiesLoaded === false) return "unknown";
  const policy = input.networkPolicy;
  if (policy === null) return "unavailable";
  if (policy.mode === "warn") {
    return policy.allow.length === 0 ? "warn-empty" : "warn-listed";
  }
  return policy.allow.length === 0 ? "enforce-empty" : "enforce-listed";
}

export function formatDomainPatternsReachSummary(
  patterns: readonly string[],
): string {
  if (patterns.length === 0) {
    return "";
  }
  if (patterns.length === 1) {
    const verdict = validateSingleSecretDomainPattern(patterns[0]);
    if (verdict.kind === "valid" && verdict.parsed.includeSubdomains) {
      return `${verdict.parsed.baseDomain} and its subdomains`;
    }
  }
  return patterns.join(", ");
}

function limitedPolicyNote(
  reach: PolicyReach,
  environmentLabel: string,
): string {
  if (reach === "enforce-empty") {
    return ` ${environmentLabel}'s enforced allow list is empty, so no domain can receive this key yet.`;
  }
  return "";
}

function limitedPatternsReachLine(input: SecretDomainReachInput): string {
  const summary = formatDomainPatternsReachSummary(input.patterns);
  const limit =
    input.patterns.length === 1
      ? `Limited to ${summary}.`
      : `Limited to: ${summary}.`;
  return `${limit}${limitedPolicyNote(policyReachOf(input), input.environmentLabel)}`;
}

function previewUnrestrictedCopy(
  reach: PolicyReach,
  environmentLabel: string,
): string {
  switch (reach) {
    case "unknown":
      return "Without a domain limit, this key will follow this environment's network policy.";
    case "unavailable":
      return "Without a domain limit, this key will follow this environment's network policy. This environment's network policy is unavailable to describe right now.";
    case "warn-empty":
      return `Without a domain limit, any domain can receive this key. ${environmentLabel} doesn't restrict destinations.`;
    case "warn-listed":
      return `Without a domain limit, any domain can receive this key. ${environmentLabel}'s allow list is in warn mode, so domains outside it aren't blocked.`;
    case "enforce-empty":
      return `Without a domain limit, no domain can receive this key yet. ${environmentLabel}'s enforced allow list is empty.`;
    case "enforce-listed":
      return `Without a domain limit, only domains on ${environmentLabel}'s enforced allow list can receive this key.`;
  }
}

function savedUnrestrictedCopy(
  reach: PolicyReach,
  environmentLabel: string,
): string {
  const lead = "Saved without a domain limit on this key.";
  switch (reach) {
    case "unknown":
      return `${lead} It follows this environment's network policy.`;
    case "unavailable":
      return `${lead} This environment's network policy was unavailable to describe here.`;
    case "warn-empty":
      return `${lead} Any domain can receive it. ${environmentLabel} doesn't restrict destinations.`;
    case "warn-listed":
      return `${lead} Any domain can receive it. ${environmentLabel}'s allow list is in warn mode, so domains outside it aren't blocked.`;
    case "enforce-empty":
      return `${lead} No domain can receive it yet. ${environmentLabel}'s enforced allow list is empty.`;
    case "enforce-listed":
      return `${lead} Only domains on ${environmentLabel}'s enforced allow list can receive it.`;
  }
}

export function describePreviewSecretDomainReach(
  input: SecretDomainReachInput,
): string {
  if (input.patterns.length > 0) {
    return limitedPatternsReachLine(input);
  }
  return previewUnrestrictedCopy(policyReachOf(input), input.environmentLabel);
}

export function describeSavedSecretDomainReach(
  input: SecretDomainReachInput,
): string {
  if (input.patterns.length > 0) {
    return limitedPatternsReachLine(input);
  }
  return savedUnrestrictedCopy(policyReachOf(input), input.environmentLabel);
}

export function environmentNetworkPolicyAllowListNote(
  mode: EnvironmentSecretsNetworkPolicyView["mode"],
): string {
  if (mode === "warn") {
    return "Warn mode: this list is not exhaustive. Other eligible destinations may still be permitted.";
  }
  return "Enforce mode: sandboxes may not reach destinations outside this list.";
}
