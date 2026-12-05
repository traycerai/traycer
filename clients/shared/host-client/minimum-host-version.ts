import {
  APP_BUILD_PQ_FLOOR,
  isHostVersionBelow,
} from "@traycer/protocol/host/minimum-host-version";
import type { HostDirectoryEntry } from "./host-directory";
import { isRemoteHostDirectoryEntry } from "./remote-fetcher";
import { resolveHeldHostPqKey } from "./host-key-pin";

export { MINIMUM_HOST_VERSION } from "@traycer/protocol/host/minimum-host-version";

export function hostVersionNeedsUpdate(
  hostVersion: string | null | undefined,
  minimumHostVersion: string,
): boolean {
  // A source-tree client passes its own `0.0.0` as the floor: it admits every host.
  if (minimumHostVersion === "0.0.0" || hostVersion == null) return false;
  return isHostVersionBelow(hostVersion, minimumHostVersion);
}

/** Local directory versions come from pid.json; remote versions from authn. */
export function hostDirectoryEntryNeedsUpdate(
  entry: HostDirectoryEntry,
  minimumHostVersion: string,
): boolean {
  if (
    APP_BUILD_PQ_FLOOR &&
    isRemoteHostDirectoryEntry(entry) &&
    resolveHeldHostPqKey(entry.hostId, entry.publicKey, entry.pqPublicKey) ===
      null
  )
    return true;
  return hostVersionNeedsUpdate(
    isRemoteHostDirectoryEntry(entry)
      ? entry.remoteStatus.appVersion
      : entry.version,
    minimumHostVersion,
  );
}
