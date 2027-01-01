import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteRegistrationIdentity } from "@traycer-clients/shared/host-client/host-connection-registry";

const cacheRegistrations = new WeakMap<object, Map<string, string>>();

function registrationBaseline(cache: object | undefined) {
  const saved = cache && cacheRegistrations.get(cache);
  if (saved) return saved;
  const lastKeyByHost = new Map<string, string>();
  if (cache) cacheRegistrations.set(cache, lastKeyByHost);
  return lastKeyByHost;
}

/** A named connection can expire while its queries remain cached. Remember
 * the last admitted registration across omissions for the life of the cache. */
export function buildHostKeyRotationSweep(deps: {
  readonly cache?: object;
  readonly sweepHostScope: (hostId: string) => void;
}): (entries: readonly HostDirectoryEntry[]) => void {
  const lastKeyByHost = registrationBaseline(deps.cache);
  return (entries) => {
    for (const entry of entries) {
      const key = remoteRegistrationIdentity(entry);
      if (key === null) continue;
      const previous = lastKeyByHost.get(entry.hostId);
      lastKeyByHost.set(entry.hostId, key);
      if (previous !== undefined && previous !== key)
        deps.sweepHostScope(entry.hostId);
    }
  };
}
