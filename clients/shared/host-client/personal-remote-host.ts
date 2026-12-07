import type { RemoteHostDirectoryEntry } from "./remote-fetcher";

/**
 * Ownership, not the credential a connection opens with, decides which of the
 * person's own data may reach a host.
 */
export function isPersonalRemoteHost(
  entry: Pick<RemoteHostDirectoryEntry, "owner" | "sandbox">,
): boolean {
  return entry.sandbox === null && entry.owner?.kind !== "team";
}

/**
 * Whether a remote host is a sandbox belonging to this person rather than a
 * team. Until step 6 lands on both ends, its desktop connection stays
 * jar-free and excludes agent commands.
 */
export function isPersonalSandboxHost(
  entry: Pick<RemoteHostDirectoryEntry, "owner" | "sandbox">,
): boolean {
  return (
    entry.sandbox !== null &&
    entry.owner?.kind !== "team" &&
    entry.sandbox.ownerTeamId === null
  );
}
