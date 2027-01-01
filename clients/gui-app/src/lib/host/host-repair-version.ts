import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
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

export function isPersonalComputer(
  isSandbox: boolean,
  ownerKind: HostOwnerPrincipal["kind"] | undefined,
): boolean {
  return !isSandbox && ownerKind !== "team";
}

const computerNames = new Intl.ListFormat("en", { type: "conjunction" });

/** Host 2.0 refuses the previous apps. The registry can't tell which are installed. */
export function hostAppUpdateWarning(
  personalComputers: readonly {
    readonly displayLabel: string;
    readonly currentVersion: string | null;
    readonly targetVersion: string;
  }[],
): string | null {
  const names = personalComputers
    .filter(
      (host) =>
        host.currentVersion?.startsWith("1.") &&
        host.targetVersion.startsWith("2."),
    )
    .map((host) => host.displayLabel);
  if (names.length === 0) return null;
  return `First update the Traycer desktop and phone apps you use with ${computerNames.format(names)}. Older apps will no longer connect to ${names.length === 1 ? "it" : "them"}.`;
}
