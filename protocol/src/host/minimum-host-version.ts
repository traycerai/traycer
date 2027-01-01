import { compareHostVersions } from "./version-order";

/**
 * The oldest host release a client or host built from this tree talks to.
 * Raised with the paired host release, independently of app-only patches.
 * 2.0.0 because a 1.x host serves terminal-agent planes and a released floor
 * this tree no longer carries, so the two cannot complete a handshake.
 *
 * Desktop people meet a raise when they choose to update. Everyone on the
 * website meets it at once, the moment the release is live.
 */
export const MINIMUM_HOST_VERSION = "2.0.0";

const LOCAL_BUILD_CORE = "0.0.0";

function coreOf(version: string): string {
  return version.split("+")[0].split("-")[0];
}

/**
 * True only when `hostVersion` names a release line below `minimum`.
 *
 * A prerelease of the minimum's own line meets it (`2.0.0-rc.1` against
 * `2.0.0`): it is built from that release's code. A version whose core is
 * `0.0.0` is a local build, never a release, and a version that is not
 * SemVer (a staging or local-install stamp) proves nothing. Neither is below.
 */
export function isHostVersionBelow(
  hostVersion: string,
  minimum: string,
): boolean {
  const comparison = compareHostVersions(hostVersion, minimum);
  if (!comparison.comparable || comparison.ordering !== "less") return false;
  const core = coreOf(hostVersion);
  return core !== LOCAL_BUILD_CORE && core !== coreOf(minimum);
}

/** The first release whose host inflates a compressed frame, `open` included. */
const FIRST_INFLATING_HOST_VERSION = "1.2.0";

/** False for a version that is missing, a local build or no SemVer: those prove nothing. */
export function hostVersionInflatesFrames(hostVersion: string | null): boolean {
  if (hostVersion === null) return false;
  const comparison = compareHostVersions(
    hostVersion,
    FIRST_INFLATING_HOST_VERSION,
  );
  return comparison.comparable && comparison.ordering !== "less";
}
