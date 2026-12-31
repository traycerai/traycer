import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { canonicalHostStaticKey } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { registrationRevisionSchema } from "@traycer/protocol/framework/host-registration";

type Observation = "initial" | "unchanged" | "replacement" | "stale";

/**
 * Compare already admitted directory rows. Remember only the registration,
 * never the owner's access or a route. A listing can go empty between polls,
 * and a delayed emit must not roll back a listener's comparison baseline.
 */
export function trackDirectoryRegistrations(): (
  entry: RemoteHostDirectoryEntry,
) => Observation {
  const lastKeyByHost = new Map<
    string,
    {
      readonly revision: string | undefined;
      readonly publicKey: string;
      readonly pqPublicKey: string | null;
    }
  >();
  return (entry) => {
    const { hostId, registrationRevision: revision, pqPublicKey } = entry;
    const previous = lastKeyByHost.get(hostId);
    if (
      revision !== undefined &&
      !registrationRevisionSchema.safeParse(revision).success
    )
      return "stale";
    if (
      previous?.revision !== undefined &&
      (revision === undefined || BigInt(revision) < BigInt(previous.revision))
    )
      return "stale";
    const publicKey = canonicalHostStaticKey(entry.publicKey);
    if (previous && previous.revision === revision) {
      const sameStatic = previous.publicKey === publicKey;
      if (sameStatic && previous.pqPublicKey === pqPublicKey)
        return "unchanged";
      if (revision !== undefined) {
        // The only addition at a fixed revision is its first hybrid key.
        if (!sameStatic || previous.pqPublicKey !== null) return "stale";
        lastKeyByHost.set(hostId, { revision, publicKey, pqPublicKey });
        return "unchanged";
      }
    }
    lastKeyByHost.set(hostId, { revision, publicKey, pqPublicKey });
    return previous === undefined ? "initial" : "replacement";
  };
}

/**
 * Watch the whole directory, including hosts without connection subscribers.
 * The first snapshot is the baseline for this window's in-memory query cache.
 * HostClient keeps the catalog and local-first history exclusions intact.
 */
export function buildHostKeyRotationSweep(deps: {
  readonly sweepHostScope: (hostId: string) => void;
}): (entries: readonly HostDirectoryEntry[]) => void {
  const observe = trackDirectoryRegistrations();
  return (entries) => {
    for (const entry of entries) {
      if (
        isRemoteHostDirectoryEntry(entry) &&
        observe(entry) === "replacement"
      ) {
        deps.sweepHostScope(entry.hostId);
      }
    }
  };
}
