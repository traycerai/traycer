// Kept free of `provider-schemas.ts` / `versioned-rpc.ts` so strict consumers
// (`packages/common`, `egress-gateway`) can import it under `noUncheckedIndexedAccess`.

import type { HostOs } from "@traycer/protocol/host/environment/host-os";

const PROVIDER_PREFIX_TO_HARNESS: Readonly<Record<string, string>> = {
  "claude-code": "claude",
};

/**
 * Splits an `env_override` key `<prefix>:<NAME>` into its prefix and variable name,
 * or returns `null` when no non-empty prefix precedes `:` or the name is empty.
 */
export function parseEnvOverrideKey(
  key: string,
): { readonly prefix: string; readonly name: string } | null {
  const separator = key.indexOf(":");
  if (separator <= 0) return null;
  const name = key.slice(separator + 1);
  if (name.length === 0) return null;
  return { prefix: key.slice(0, separator), name };
}

/**
 * Canonical harness prefix for a provider or harness id (`claude-code` -> `claude`);
 * unknown prefixes are returned unchanged.
 */
export function canonicalEnvOverridePrefix(prefix: string): string {
  if (!Object.hasOwn(PROVIDER_PREFIX_TO_HARNESS, prefix)) return prefix;
  return PROVIDER_PREFIX_TO_HARNESS[prefix] ?? prefix;
}

/**
 * Canonical `env_override` key (`claude-code:NAME` -> `claude:NAME`);
 * unknown prefixes and malformed keys are returned unchanged.
 */
export function canonicalEnvOverrideKey(key: string): string {
  const parts = parseEnvOverrideKey(key);
  if (parts === null) return key;
  const canonicalPrefix = canonicalEnvOverridePrefix(parts.prefix);
  return canonicalPrefix === parts.prefix
    ? key
    : `${canonicalPrefix}:${parts.name}`;
}

/** Whether `key` is already in its canonical `env_override` key form. */
function isCanonicalEnvOverrideKey(key: string): boolean {
  return canonicalEnvOverrideKey(key) === key;
}

/**
 * Extracts the bare variable name when `key` belongs to `harnessOrProviderId`
 * (accepting both `claude:NAME` and `claude-code:NAME` for Claude Code), else `null`.
 */
export function envOverrideVarNameForHarness(
  key: string,
  harnessOrProviderId: string,
): string | null {
  const parts = parseEnvOverrideKey(key);
  if (parts === null) return null;
  return canonicalEnvOverridePrefix(parts.prefix) ===
    canonicalEnvOverridePrefix(harnessOrProviderId)
    ? parts.name
    : null;
}

/**
 * Every key form an `env_override` row may carry for the same variable
 * (canonical form first, followed by any legacy provider-id alias).
 */
export function envOverrideKeyAliases(key: string): readonly string[] {
  const canonical = canonicalEnvOverrideKey(key);
  const parts = parseEnvOverrideKey(canonical);
  if (parts === null) return [key];
  const aliases: string[] = [canonical];
  for (const [providerPrefix, harnessPrefix] of Object.entries(
    PROVIDER_PREFIX_TO_HARNESS,
  )) {
    if (harnessPrefix === parts.prefix) {
      aliases.push(`${providerPrefix}:${parts.name}`);
    }
  }
  return aliases;
}

interface EnvOverrideChoiceCandidate {
  readonly key: string;
  readonly os: HostOs | "any" | null;
  readonly revision: bigint | number | string | null;
}

/**
 * Target OS scope when choosing between stored `env_override` forms:
 * - A concrete `HostOs`: admits only `row.os === scope` and `any`/`null`; own OS beats `any`.
 * - `"projected"`: caller already filtered to applicable rows (e.g. host projected entries or
 *   one OS bucket); any concrete OS beats `any`/`null`.
 * - `null`: host OS unknown or `any`-only context; admits only `any`/`null` rows.
 */
type EnvOverrideOsScope = HostOs | "projected" | null;

/** Below every stored revision. Not `-1n`: some consumers compile below ES2020. */
const UNKNOWN_REVISION = BigInt(-1);

function parseRevision(value: bigint | number | string | null): bigint {
  if (value === null) return UNKNOWN_REVISION;
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0
      ? BigInt(value)
      : UNKNOWN_REVISION;
  }
  return /^(0|[1-9][0-9]*)$/.test(value) ? BigInt(value) : UNKNOWN_REVISION;
}

function isRowApplicable(
  rowOs: HostOs | "any" | null,
  scope: EnvOverrideOsScope,
): boolean {
  if (scope === "projected" || rowOs === null || rowOs === "any") return true;
  return scope !== null && rowOs === scope;
}

function isSpecificOsRow(
  rowOs: HostOs | "any" | null,
  scope: EnvOverrideOsScope,
): boolean {
  if (rowOs === null || rowOs === "any") return false;
  return scope === "projected" || rowOs === scope;
}

/**
 * Compares two applicable `env_override` rows for one variable.
 * Positive when `candidate` beats `current`, negative when `current` wins, `0` on tie.
 *
 * Precedence:
 * 1. Own OS beats `any`, whatever the key form.
 * 2. Higher revision wins.
 * 3. Canonical key (`claude:NAME`) beats a legacy alias (`claude-code:NAME`).
 */
function compareEnvOverrideCandidates(
  candidate: EnvOverrideChoiceCandidate,
  current: EnvOverrideChoiceCandidate,
  scope: EnvOverrideOsScope,
): number {
  const candidateSpecific = isSpecificOsRow(candidate.os, scope);
  const currentSpecific = isSpecificOsRow(current.os, scope);
  if (candidateSpecific !== currentSpecific) {
    return candidateSpecific ? 1 : -1;
  }
  const candidateRev = parseRevision(candidate.revision);
  const currentRev = parseRevision(current.revision);
  if (candidateRev !== currentRev) {
    return candidateRev > currentRev ? 1 : -1;
  }
  const candidateCanonical = isCanonicalEnvOverrideKey(candidate.key);
  const currentCanonical = isCanonicalEnvOverrideKey(current.key);
  if (candidateCanonical !== currentCanonical) {
    return candidateCanonical ? 1 : -1;
  }
  return 0;
}

/**
 * Picks the single winning `env_override` row for one variable under `scope`,
 * returning `null` when no candidate applies to `scope`.
 */
export function chooseEnvOverrideRow<T extends EnvOverrideChoiceCandidate>(
  candidates: readonly T[],
  scope: EnvOverrideOsScope,
): T | null {
  let winner: T | null = null;
  for (const candidate of candidates) {
    if (!isRowApplicable(candidate.os, scope)) continue;
    if (
      winner === null ||
      compareEnvOverrideCandidates(candidate, winner, scope) > 0
    ) {
      winner = candidate;
    }
  }
  return winner;
}
