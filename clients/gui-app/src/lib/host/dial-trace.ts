import {
  hostConnectionRegistryHasSource,
  readHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostUnavailability,
  isRelayFuseRecoveryCandidate,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  readDialInitiator,
  type DialInitiator,
} from "@traycer-clients/shared/host-transport/remote/dial-initiator";

/**
 * Directory verdict printed on a dial failure.
 *
 * `indeterminate` stays `indeterminate`. The reachability hook folds that
 * answer into "try the dial", and the trace has to keep the two apart.
 * `offline-fuse` is an offline listing the fuse window still dials.
 */
export function directoryVerdictToken(
  entry: HostDirectoryEntry | null,
  directoryInstalled: boolean,
): string {
  if (!directoryInstalled) return "directory-unread";
  if (entry === null) return "unlisted";
  const unavailability = hostUnavailability(entry);
  if (unavailability === null) return "reachable";
  if (unavailability === "indeterminate") return "indeterminate";
  if (isRelayFuseRecoveryCandidate(entry)) return "offline-fuse";
  return "offline";
}

/**
 * Live initiator and directory verdict for one computer.
 *
 * A noted initiator (an explicit open, an other-origin feed) wins over the
 * builder's own fallback. The session reads these when it logs, so a note
 * made after the session was cached is still the one that prints.
 */
export function dialTraceFor(
  hostId: string,
  fallback: DialInitiator,
): {
  readonly dialInitiator: () => string;
  readonly directoryVerdict: () => string;
} {
  return {
    dialInitiator: () => {
      const noted = readDialInitiator(hostId);
      return noted === "unspecified" ? fallback : noted;
    },
    directoryVerdict: () =>
      directoryVerdictToken(
        readHostDirectoryEntry(hostId),
        hostConnectionRegistryHasSource(),
      ),
  };
}
