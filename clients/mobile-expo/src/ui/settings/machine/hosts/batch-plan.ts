import {
  compareSemver,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import type { HostBatchUpdateTarget } from "../reference/batch-update";
import { hostPolicyWritable } from "../reference/host-policy-write-route";

/** The newest version any of `targets` can take, or null when none has one. */
export function highestTarget(
  targets: readonly HostListRowItem[],
  fallback: string | null,
): string | null {
  return targets.reduce<string | null>((best, { latestAvailableVersion }) => {
    if (latestAvailableVersion === null) return best;
    return best === null ||
      (compareSemver(best, latestAvailableVersion) ?? 0) < 0
      ? latestAvailableVersion
      : best;
  }, fallback);
}

export interface Batch {
  readonly title: string;
  readonly action: string;
  readonly showsTarget: boolean;
  readonly version: string;
  readonly targets: readonly HostBatchUpdateTarget[];
}

export function batchOf(
  hosts: readonly HostListRowItem[],
  version: string,
): Batch {
  const targets = hosts
    .filter((host) => hostPolicyWritable(host.policyRoute))
    .map((host) => ({
      ...host,
      targetVersion: host.latestAvailableVersion ?? version,
    }));
  const first = targets[0]?.targetVersion;
  const shared =
    first !== undefined &&
    first.length > 0 &&
    targets.every(({ targetVersion }) => targetVersion === first);
  const action = `Update ${targets.length} ${targets.length === 1 ? "host" : "hosts"}`;
  return {
    title: shared ? `${action} to Traycer ${first}` : action,
    action,
    showsTarget: !shared,
    version,
    targets,
  };
}
