import type { ProviderId } from "@traycer/protocol/host/provider-schemas";

export const ANTIGRAVITY_CLI_MIN_VERSION = "1.5.31";

/**
 * Whether the user may point this provider at an executable of their own
 * ("Add custom path" in the CLI section).
 *
 * A deliberate mirror of the host's `providerSupportsCustomCliPath`
 * (`traycer-host/src/domain/providers/provider-cli-path-support.ts`). Every
 * provider supports custom CLI paths on personal hosts; a team host continues
 * to serve `packId: "antigravity"`.
 */
export function providerSupportsCustomCliPath(
  _providerId: ProviderId,
): boolean {
  return true;
}

const STRICT_SEMVER_RE =
  /^v?(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?<prerelease>-[0-9A-Za-z.-]+|)(?:\+[0-9A-Za-z.-]+)?$/u;
const MIN_VERSION_PARTS = [1, 5, 31] as const;

export function isBelowAntigravityCliMinVersion(
  version: string | null,
): boolean {
  if (version === null) return false;
  const groups = STRICT_SEMVER_RE.exec(version.trim())?.groups;
  if (groups === undefined) return false;
  const major = Number(groups.major);
  const minor = Number(groups.minor);
  const patch = Number(groups.patch);
  if (major !== MIN_VERSION_PARTS[0]) return major < MIN_VERSION_PARTS[0];
  if (minor !== MIN_VERSION_PARTS[1]) return minor < MIN_VERSION_PARTS[1];
  if (patch !== MIN_VERSION_PARTS[2]) return patch < MIN_VERSION_PARTS[2];
  return groups.prerelease.length > 0;
}

/**
 * Why "Add custom path" is held for this provider at the static provider level,
 * or null when it is not. Antigravity's dynamic host/plane gate lives in
 * {@link antigravityCliCustomPathHeldReason}.
 */
export function providerCustomCliPathHeldReason(
  _providerId: ProviderId,
): string | null {
  return null;
}

/**
 * Why "Add custom path" is held for Antigravity on the current host, or null
 * when the `agy` CLI picker is active.
 */
export function antigravityCliCustomPathHeldReason(input: {
  readonly isServerPackTable: boolean;
}): string | null {
  if (input.isServerPackTable) {
    return "Custom CLI paths aren't available on a team computer.";
  }
  return null;
}
