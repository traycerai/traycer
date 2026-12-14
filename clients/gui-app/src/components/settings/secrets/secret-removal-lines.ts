import type {
  EnvironmentSecretRemoval,
  EnvironmentSecretRemovalV12,
} from "@traycer/protocol/host/environment-schemas";
import type {
  HostListItem,
  HostListResponse,
} from "@traycer/protocol/host/host-status";

type RemovalTarget = EnvironmentSecretRemovalV12["targets"][number];

/**
 * `removal` with each target's failure from the list's copy of the same
 * removal: the versions read is the newer fact about how far it reached,
 * and carries no failures. A target no longer `requested` has none.
 */
export function removalWithFailures(
  removal: EnvironmentSecretRemoval,
  listed: EnvironmentSecretRemovalV12 | null,
): EnvironmentSecretRemovalV12 {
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
 * The hosts that said they couldn't delete their copy: "dev-box couldn't
 * delete its copy", "2 hosts couldn't delete their copies", or null when
 * none did.
 */
export function failedHostsText(
  removal: EnvironmentSecretRemovalV12,
  nameOf: (target: RemovalTarget) => string,
): string | null {
  const failed = removal.targets.filter(
    (target) =>
      target.target === "host" &&
      target.state === "requested" &&
      target.failedAt !== null,
  );
  if (failed.length === 0) return null;
  if (failed.length > 1) {
    return `${failed.length} hosts couldn't delete their copies`;
  }
  return `${nameOf(failed[0])} couldn't delete its copy`;
}

/**
 * Whether a host is off: not running, so it neither holds a connection nor
 * reads a delete until it next starts. A suspended or stopped sandbox and a
 * computer the registry reads offline are the same case.
 */
function hostIsOff(host: HostListItem): boolean {
  return (
    host.status.connectivity === "offline" ||
    host.sandboxState === "suspended" ||
    host.sandboxState === "stopped"
  );
}

/** The registry's hosts that are off; an unread registry knows of none. */
export function offHostIds(
  registry: HostListResponse | null | undefined,
): ReadonlySet<string> {
  return new Set(
    (registry?.hosts ?? []).filter(hostIsOff).map((host) => host.hostId),
  );
}

/**
 * The hosts a removal still waits on, split by whether they are off. A host
 * that is off deletes its copy when it next starts and reports; nothing
 * starts it to do so, so it is not waited on the way a running host is.
 */
export function owedHosts(
  removal: EnvironmentSecretRemovalV12,
  offHosts: ReadonlySet<string>,
): {
  readonly waiting: readonly RemovalTarget[];
  readonly off: readonly RemovalTarget[];
} {
  const owed = removal.targets.filter(
    (target) => target.target === "host" && target.state === "requested",
  );
  const off = (target: RemovalTarget) =>
    target.hostId !== null && offHosts.has(target.hostId);
  return {
    waiting: owed.filter((target) => !off(target)),
    off: owed.filter(off),
  };
}

/**
 * The part of a removal line for the owed hosts that are off: "35 that are
 * off delete their copies when they next start", or "…delete theirs…" after
 * a waiting part that already names the copies; one host reads "1 that is
 * off deletes its copy when it next starts". Every removal line says it with
 * these words.
 */
export function offHostsText(
  off: readonly RemovalTarget[],
  afterWaiting: boolean,
): string | null {
  if (off.length === 0) return null;
  if (off.length === 1)
    return "1 that is off deletes its copy when it next starts";
  return `${off.length} that are off delete ${afterWaiting ? "theirs" : "their copies"} when they next start`;
}

/**
 * Whether a Retry can move an unfinished removal: it republishes the delete
 * and starts nothing, so it cannot help a removal that waits only on hosts
 * that are off and has no failure to retry.
 */
export function removalRetryHelps(
  removal: EnvironmentSecretRemovalV12,
  offHosts: ReadonlySet<string>,
): boolean {
  if (removal.outcome === "destroyed") return false;
  const { waiting, off } = owedHosts(removal, offHosts);
  return (
    waiting.length > 0 ||
    off.length === 0 ||
    off.some((target) => target.failedAt !== null)
  );
}
