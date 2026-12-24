import type { ListedSecretRemoval } from "@traycer-clients/shared/environment/configuration-secrets";
import type { EnvironmentSecretRemoval } from "@traycer/protocol/host/environment-schemas";

export type RemovalTarget = ListedSecretRemoval["targets"][number];

/**
 * `removal` with each target's failure from the list's copy of the same
 * removal: the versions read is the newer fact about how far it reached,
 * and carries no failures. A target no longer `requested` has none.
 */
export function removalWithFailures(
  removal: EnvironmentSecretRemoval | ListedSecretRemoval,
  listed: ListedSecretRemoval | null,
): ListedSecretRemoval {
  return {
    ...removal,
    targets: removal.targets.map((target) => ({
      ...target,
      failedAt:
        target.state === "requested"
          ? (listed?.targets.find(
              (entry) =>
                entry.target === target.target &&
                entry.hostId === target.hostId,
            )?.failedAt ?? null)
          : null,
    })),
  };
}

/**
 * The hosts still holding a copy that `removal` names. A list with
 * `targetCounts` may name fewer than it counts: only the ones that couldn't
 * delete their copy, and the last one waited on.
 */
export function namedWaitingHosts(
  removal: ListedSecretRemoval,
): readonly RemovalTarget[] {
  return removal.targets.filter(
    (target) => target.target === "host" && target.state === "requested",
  );
}

/**
 * How many hosts still hold a copy, and how many deleted theirs. The broker's
 * own slots are copies the person never sees, so they are not counted.
 */
export function removalHostCounts(removal: ListedSecretRemoval): {
  readonly waiting: number;
  readonly removed: number;
} {
  if (removal.targetCounts !== undefined) {
    return {
      waiting: removal.targetCounts.requested,
      removed: removal.targetCounts.confirmed,
    };
  }
  return {
    waiting: namedWaitingHosts(removal).length,
    removed: removal.targets.filter(
      (target) => target.target === "host" && target.state === "confirmed",
    ).length,
  };
}

/**
 * The hosts that said they couldn't delete their copy: "dev-box couldn't
 * delete its copy", "2 hosts couldn't delete their copies", or null when
 * none did.
 */
export function failedHostsText(
  removal: ListedSecretRemoval,
  nameOf: (target: RemovalTarget) => string,
): string | null {
  const failed = namedWaitingHosts(removal).filter(
    (target) => target.failedAt !== null,
  );
  if (failed.length === 0) return null;
  if (failed.length > 1) {
    return `${failed.length} hosts couldn't delete their copies`;
  }
  return `${nameOf(failed[0])} couldn't delete its copy`;
}
