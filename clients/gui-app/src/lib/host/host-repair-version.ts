import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  compareHostVersions,
  STABLE_VERSION_PATTERN,
} from "@traycer/protocol/host/version-order";

let hostRepairVersion: string | null = null;

/**
 * Set by the web entry before render. The release must already be published.
 * The compatibility floor alone need never have shipped.
 */
export function setHostRepairVersion(version: string | null): void {
  if (version === null || !STABLE_VERSION_PATTERN.test(version)) {
    hostRepairVersion = null;
    return;
  }
  const comparison = compareHostVersions(version, MINIMUM_HOST_VERSION);
  hostRepairVersion =
    comparison.comparable && comparison.ordering !== "less" ? version : null;
}

export function getHostRepairVersion(): string | null {
  return hostRepairVersion;
}
